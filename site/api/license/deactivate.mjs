import { bindRoute } from '../../server.mjs'

const route = bindRoute('/api/license/deactivate')

export default route
export { route as POST }
