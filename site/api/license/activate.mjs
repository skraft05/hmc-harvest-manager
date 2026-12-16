import { bindRoute } from '../../server.mjs'

const route = bindRoute('/api/license/activate')

export default route
export { route as POST }
