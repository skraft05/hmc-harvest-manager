import { bindRoute } from '../server.mjs'

const route = bindRoute('/api/download')

export default route
export { route as GET }
